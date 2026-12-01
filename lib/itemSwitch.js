import GObject from 'gi://GObject';
import Pango from 'gi://Pango';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export const ItemSwitch = GObject.registerClass(
class ItemSwitch extends PopupMenu.PopupSwitchMenuItem {
    _init(label, state) {
        super._init(label, state);
        this.add_style_class_name('andromeda-desktop-rev2-row');
        this.add_style_class_name('andromeda-desktop-toggle-row');
        this.set_style('height: auto;');
        this.label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        this.label.x_expand = true;
    }

    activate() {
        this.toggle();
    }
});
