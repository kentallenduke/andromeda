import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

export const PanelLeaveCopy = GObject.registerClass(
class PanelLeaveCopy extends Clutter.Clone {
    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(box) {
        // We copy at the source's last size. Clutter.Clone's allocator would
        // force a new preferred-size allocation on the hidden source.
        this.set_allocation(box);
        // Clutter still lays out a hidden source while its clone is mapped, but
        // the source's parent skips it. Give it back its stored allocation.
        const source = this.source;
        if (!source?.get_stage() || source.visible)
            return;
        const {x1, y1, x2, y2} = source.allocation;
        // allocate() subtracts the margins from its input box.
        if (x2 >= x1 && y2 >= y1) {
            source.allocate(new Clutter.ActorBox({x1: x1 - source.margin_left, x2: x2 + source.margin_right,
                y1: y1 - source.margin_top, y2: y2 + source.margin_bottom}));
        }
    }
});
