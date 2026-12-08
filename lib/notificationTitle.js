import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';

import {largeTextEnabled} from './textLayout.js';

export const NotificationTitleLayout = GObject.registerClass(
class NotificationTitleLayout extends Clutter.BoxLayout {
    constructor(getExpansion = () => 1, getRtl = () => undefined) {
        super();
        this._getExpansion = getExpansion;
        this._getRtl = getRtl;
    }

    _flow(title, meta, width, rtl) {
        if (width < 0 || !title?.visible || !title.clutter_text.line_wrap)
            return null;

        const showMeta = meta?.visible;
        // Measure past the collapsed CSS max-width. Only the row width can cut off expanded meta.
        const metaNatural = showMeta ? Math.ceil(meta.clutter_text.get_preferred_width(-1)[1] +
            width - meta.get_theme_node().adjust_for_width(width)) : 0;
        const metaWidth = Math.min(width, metaNatural);
        if (Math.ceil(title.get_preferred_width(-1)[1]) + metaNatural <= width &&
            (!showMeta || metaNatural <= Math.ceil(meta.get_preferred_width(-1)[1])))
            return null;

        const metaHeight = showMeta ? Math.ceil(meta.get_preferred_height(metaWidth)[1]) : 0;
        const oneLineHeight = Math.ceil(Math.max(title.get_preferred_height(-1)[1], metaHeight));
        if (!showMeta) {
            const titleHeight = Math.ceil(title.get_preferred_height(width)[1]);
            return {title, titleHeight, oneLineHeight, height: titleHeight};
        }

        const titleNode = title.get_theme_node();
        const content = titleNode.get_content_box(new Clutter.ActorBox({x1: 0, x2: width, y1: 0, y2: 0}));
        const text = title.clutter_text;
        const units = text.get_resource_scale() * Pango.SCALE;
        // The live layout may still be using a different width from the previous allocation.
        const layout = text.get_layout().copy();
        layout.set_wrap(Pango.WrapMode.WORD_CHAR);
        layout.set_ellipsize(Pango.EllipsizeMode.NONE);
        layout.set_height(-1);
        layout.set_width(Math.round(content.get_width() * units));
        const lines = layout.get_iter();
        while (!lines.at_last_line())
            lines.next_line();
        const [, last] = lines.get_line_extents();
        const [lastTop, lastBottom] = lines.get_line_yrange();
        const textHeight = Math.ceil(lastBottom / units);
        const titleHeight = Math.ceil(titleNode.adjust_preferred_height(textHeight, textHeight)[1]);
        const offset = Math.ceil(rtl ? width - content.x1 - last.x / units
            : content.x1 + (last.x + last.width) / units);
        let metaOffset = 0;
        let metaY = titleHeight;
        const metaDropped = offset + metaNatural > width;
        if (!metaDropped) {
            metaOffset = offset;
            metaY = Math.max(content.y1 + Math.round(lastTop / units), titleHeight - metaHeight);
        }
        const height = Math.max(titleHeight, metaY + metaHeight);
        return {title, meta, titleHeight, metaNatural, metaHeight, metaOffset, metaY, metaDropped, oneLineHeight, height};
    }

    vfunc_get_preferred_height(container, forWidth) {
        const [title, meta] = container.get_children();
        const rtl = this._getRtl() ?? (container.get_text_direction() === Clutter.TextDirection.RTL);
        const flow = this._flow(title, meta, Math.floor(forWidth), rtl);
        if (!flow)
            return super.vfunc_get_preferred_height(container, forWidth);
        const {oneLineHeight, height} = flow;
        const blended = oneLineHeight + Math.round((height - oneLineHeight) * this._getExpansion());
        return [blended, blended];
    }

    _metaClipInsets(meta, width, height) {
        const separator = meta.text.match(/^(?:\u200e · |\u200f· )/);
        if (!separator)
            return [0, 0];

        const text = meta.clutter_text;
        const layout = text.get_layout().copy();
        const prefixRtl = layout.get_direction(0) === Pango.Direction.RTL;
        layout.set_width(-1);
        layout.set_text(separator[0], -1);
        const advance = layout.get_size()[0] / (text.get_resource_scale() * Pango.SCALE);
        const content = meta.get_theme_node().get_content_box(
            new Clutter.ActorBox({x1: 0, x2: width, y1: 0, y2: height}));
        return [Math.round(content.x1 + (prefixRtl ? 0 : advance)),
            Math.round(width - content.x2 + (prefixRtl ? advance : 0))];
    }

    _allocateFlow(box, width, rtl, flow) {
        const {title, meta, titleHeight, metaNatural, metaHeight, metaOffset, metaY, metaDropped} = flow;
        const originX = Math.round(box.x1);
        const originY = Math.round(box.y1);
        title.allocate(new Clutter.ActorBox({x1: originX, x2: originX + width,
            y1: originY, y2: originY + titleHeight}));
        if (meta) {
            const [clipLeft, clipRight] = metaDropped ? this._metaClipInsets(meta, metaNatural, metaHeight) : [0, 0];
            const trim = clipLeft + clipRight;
            // Give the prefix room outside the row so it doesn't take space from the visible text.
            const metaWidth = Math.min(width + trim, metaNatural);
            if (trim)
                meta.set_clip(clipLeft, 0, metaWidth - trim, metaHeight);
            else if (meta.has_clip)
                meta.remove_clip();
            const x = originX + (rtl ? width - metaOffset - metaWidth + clipRight : metaOffset - clipLeft);
            const y = originY + metaY;
            meta.allocate(new Clutter.ActorBox({x1: x, x2: x + metaWidth, y1: y, y2: y + metaHeight}));
        }
    }

    vfunc_allocate(container, box) {
        const [title, meta] = container.get_children();
        const containerRtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const rtl = this._getRtl() ?? containerRtl;
        const flowWidth = Math.floor(box.get_width());
        const flow = this._flow(title, meta, flowWidth, rtl);
        if (!flow?.meta && meta?.has_clip)
            meta.remove_clip();
        if (flow) {
            this._allocateFlow(box, flowWidth, rtl, flow);
            return;
        }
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
        if (rtl !== containerRtl) {
            // Keep BoxLayout's width distribution. Reflect its allocations
            // so the timestamp follows the title's reading order.
            const edge = box.x1 + box.x2;
            for (const child of container.get_children()) {
                if (!child.visible)
                    continue;
                const allocation = child.allocation.copy();
                [allocation.x1, allocation.x2] = [edge - allocation.x2, edge - allocation.x1];
                child.allocate(allocation);
            }
        }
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
