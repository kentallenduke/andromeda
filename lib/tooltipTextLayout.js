import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

export const TooltipTextLayout = GObject.registerClass(
class TooltipTextLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        for (const child of container.get_children()) {
            if (!child.visible)
                continue;
            const width = Math.round(child.get_preferred_width(-1)[1]);
            const height = Math.round(child.get_preferred_height(width)[1]);
            const x = Math.round((box.x1 + box.x2 - width) / 2);
            const y = Math.round((box.y1 + box.y2 - height) / 2);
            child.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
        }
    }
});
