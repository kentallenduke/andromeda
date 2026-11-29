import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {largeTextEnabled} from './textLayout.js';

export const NotificationTitleLayout = GObject.registerClass(
class NotificationTitleLayout extends Clutter.BoxLayout {
    vfunc_allocate(container, box) {
        const [title, meta] = container.get_children();
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        if (title?.visible && meta?.visible && largeTextEnabled()) {
            const width = Math.floor(box.get_width());
            const titleWidth = Math.min(width, Math.ceil(title.get_preferred_width(-1)[1]));
            const metaWidth = Math.min(width - titleWidth, Math.ceil(meta.get_preferred_width(-1)[1]));
            const allocate = (child, offset, size) => {
                const x = Math.round(box.x1) + (rtl ? width - offset - size : offset);
                child.allocate(new Clutter.ActorBox({
                    x1: x, x2: x + size, y1: box.y1, y2: box.y2,
                }));
            };
            allocate(title, 0, titleWidth);
            allocate(meta, titleWidth, metaWidth);
            return;
        }

        super.vfunc_allocate(container, box);
        if (!title?.visible || !meta?.visible)
            return;
        // Pango stretches an ellipsis's advance. At text scale 1, keep
        // the metadata next to the visible ink as in the stock-sized row.
        const layout = title.clutter_text.get_layout();
        if (!layout.is_ellipsized())
            return;
        const [ink, logical] = layout.get_pixel_extents();
        const slack = Math.max(0, rtl ? ink.x - logical.x
            : logical.x + logical.width - ink.x - ink.width) / title.clutter_text.get_resource_scale();
        const shift = rtl ? slack : -slack;
        const allocation = meta.allocation.copy();
        allocation.x1 += shift;
        allocation.x2 += shift;
        meta.allocate(allocation);
    }
});
