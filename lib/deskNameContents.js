import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {deskNameContents, deskNameWidth} from './deskNameGeometry.js';

const boxAt = (x, y, width, height) => new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});

export const DeskNameContents = GObject.registerClass(
class DeskNameContents extends St.Widget {
    // restOpacity: how much of a non-current name's pill shows at rest (the overview's names sit on the wallpaper).
    _init(label, pill, pencil, outset, restOpacity = 0) {
        super._init({x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.label = label;
        this.pill = pill;
        this.pencil = pencil;
        this.outset = outset;
        this.restOpacity = restOpacity;
        this.entry = null;
        this.textWidth = 0;
        this.pillWidth = null;
        this.growth = 0;
        this.add_child(pill);
        this.add_child(label);
        this.add_child(pencil);
    }

    syncGrowth(value, active, editing) {
        this.growth = value;
        this.pill.opacity = editing ? 0 : Math.round(255 * (active ? 1 : this.restOpacity + (1 - this.restOpacity) * value));
        this.pencil.opacity = editing ? 0 : Math.round(0.75 * 255 * value);
    }

    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        if (this.entry?.visible) {
            this.entry.allocate(boxAt(0, 0, width, height));
            return;
        }
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const pillWidth = this.pillWidth ?? deskNameWidth(width, this.textWidth, this.growth, scale, this.outset);
        const {pillX, pencilX, pencilSize, labelX, labelWidth} = deskNameContents(width, pillWidth, this.growth, scale, rtl);
        this.pill.allocate(boxAt(pillX, 0, pillWidth, height));
        this.label.allocate(boxAt(labelX, 0, labelWidth, height));
        this.pencil.allocate(boxAt(pencilX, Math.round((height - pencilSize) / 2), pencilSize, pencilSize));
    }
});

export function watchDeskName(label, owner, invalidate) {
    label.connectObject('notify::text', invalidate, 'style-changed', invalidate,
        'notify::mapped', () => {
            if (label.mapped)
                invalidate();
        }, owner);
    label.clutter_text.connectObject('resource-scale-changed', invalidate, GObject.ConnectFlags.AFTER, owner);
}
