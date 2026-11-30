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
    }
});
