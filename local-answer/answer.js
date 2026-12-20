import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

const CENTER = Gtk.Align.CENTER;

function accessibleName(widget, name) {
    widget.update_property([Gtk.AccessibleProperty.LABEL], [name]);
}

function icon(name, size) {
    return new Gtk.Image({icon_name: name, pixel_size: size, valign: CENTER});
}

const BubbleLayout = GObject.registerClass(
class BubbleLayout extends Gtk.LayoutManager {
    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(widget, orientation, forSize) {
        const child = widget.get_first_child();
        if (!child || !child.should_layout())
            return [0, 0, -1, -1];
        if (orientation === Gtk.Orientation.HORIZONTAL) {
            const [min, nat] = child.measure(orientation, -1);
            return [Math.min(min, nat), nat, -1, -1];
        }
        const limit = forSize > 0 ? Math.max(1, Math.min(300, Math.floor(forSize * 0.8))) : -1;
        return child.measure(orientation, limit);
    }

    vfunc_allocate(widget, width, height, baseline) {
        const child = widget.get_first_child();
        if (!child || !child.should_layout())
            return;
        const limit = Math.max(1, Math.min(300, Math.floor(width * 0.8)));
        const [min, nat] = child.measure(Gtk.Orientation.HORIZONTAL, -1);
        const childWidth = Math.max(Math.min(min, width), Math.min(limit, nat));
        const x = Math.max(0, width - childWidth);
        child.size_allocate(new Gdk.Rectangle({x, y: 0, width: childWidth, height}), baseline);
    }
});

export function createUserBubbleRow(text) {
    const attrs = new Pango.AttrList();
    attrs.insert(Pango.attr_insert_hyphens_new(false));
    const bubble = new Gtk.Label({
        // Keep visual breaks within one Pango paragraph so the line limit spans the message.
        label: text.replace(/\r\n|[\r\n\u2029]/gu, '\u2028'),
        attributes: attrs,
        xalign: 0,
        wrap: true,
        wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.END,
        lines: 8,
    });
    bubble.add_css_class('answer-user-bubble');
    const row = new Adw.Bin({child: bubble, hexpand: true});
    row.set_layout_manager(new BubbleLayout());
    return row;
}

export function createAnswerField(entry, send) {
    const field = new Gtk.Box({spacing: 4, valign: CENTER, margin_start: 12, margin_end: 12,
        margin_top: 8, margin_bottom: 12});
    field.add_css_class('answer-field');
    field.append(entry);
    field.append(send);
    return field;
}

export function followAnswerScroll(scroll, following, setFollowing) {
    const adjustment = scroll.vadjustment;
    const bottom = () => Math.max(adjustment.lower, adjustment.upper - adjustment.page_size);
    const changed = adjustment.connect('changed', () => {
        if (following()) {
            scroll.add_tick_callback(() => {
                if (following())
                    adjustment.value = bottom();
                return false;
            });
        }
    });
    const moved = adjustment.connect('value-changed', () => setFollowing(adjustment.value >= bottom() - 2));
    return () => {
        adjustment.disconnect(changed);
        adjustment.disconnect(moved);
    };
}

export function trackAnswerKey(privacy, key, state) {
    const shortcuts = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK;
    const unicode = Gdk.keyval_to_unicode(key);
    privacy.key(state & shortcuts ? null : unicode >= 32 ? String.fromCodePoint(unicode)
        : key === Gdk.KEY_BackSpace || key === Gdk.KEY_Delete ? '' : null);
}

export function answerButton(name, primary, run, iconName = null, iconSize = 16) {
    const text = new Gtk.Label({label: name, wrap: true,
        wrap_mode: Pango.WrapMode.WORD_CHAR, justify: Gtk.Justification.CENTER});
    let child = text;
    if (iconName) {
        const content = new Gtk.Box({spacing: 4, halign: CENTER});
        content.append(icon(iconName, iconSize));
        content.append(text);
        child = content;
    }
    const button = new Gtk.Button({child});
    accessibleName(button, name);
    button.add_css_class('answer-button');
    if (primary)
        button.add_css_class('suggested-action');
    button.connect('clicked', () => run(button));
    return button;
}
